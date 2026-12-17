# GitHub OIDC provider
resource "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"

  client_id_list = [
    "sts.amazonaws.com"
  ]

  thumbprint_list = [
    "ab9d0263244dd0326eb67015705a667e79cfe998"
  ]

  lifecycle {
    prevent_destroy = true
  }
}

# GitHub ECR trust policy
locals {
  github_trust_policy = jsonencode({
    Version = "2012-10-17"

    Statement = [
      {
        Effect = "Allow"

        Principal = {
          Federated = aws_iam_openid_connect_provider.github.arn
        }

        Action = "sts:AssumeRoleWithWebIdentity"

        Condition = {
          StringEquals = {
            "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = "repo:wkq12345@203502208/techops@1468270609:ref:refs/heads/main"
          }
        }
      }
    ]
  })
}

# Shared GitHub trust policy
locals {
  github_deploy_trust_policy = jsonencode({
    Version = "2012-10-17"

    Statement = [
      {
        Effect = "Allow"

        Principal = {
          Federated = aws_iam_openid_connect_provider.github.arn
        }

        Action = "sts:AssumeRoleWithWebIdentity"

        Condition = {
          StringEquals = {
            "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"

            "token.actions.githubusercontent.com:sub" = [
              "repo:wkq12345@203502208/techops@1468270609:ref:refs/heads/main",
              "repo:wkq12345@203502208/techops@1468270609:environment:production",
              "repo:wkq12345@203502208/techops@1468270609:environment:production-review"
            ]
          }
        }
      }
    ]
  })
}


# EC2 role
resource "aws_iam_role" "ec2" {
  name                 = "TechOpsEC2Role"
  path                 = "/"
  description          = "Allows EC2 instances to call AWS services on your behalf."
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "ec2.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })

  lifecycle {
    prevent_destroy = true
  }
}

# GitHub ECR publishing role
resource "aws_iam_role" "github_ecr" {
  name                 = "TechOpsGitHubECRPushRole"
  path                 = "/"
  max_session_duration = 3600
  assume_role_policy   = local.github_trust_policy

  lifecycle {
    prevent_destroy = true
  }
}

# GitHub deployment role
resource "aws_iam_role" "github_deploy" {
  name                 = "TechOpsGitHubDeployRole"
  path                 = "/"
  max_session_duration = 3600

  assume_role_policy = local.github_deploy_trust_policy

  lifecycle {
    prevent_destroy = true
  }
}

# Systems Manager access
resource "aws_iam_role_policy_attachment" "ec2_ssm" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# ECR image pulling
resource "aws_iam_role_policy_attachment" "ec2_ecr" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryPullOnly"
}

# CloudWatch agent access
resource "aws_iam_role_policy_attachment" "ec2_cloudwatch" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy"
}


# Upload PostgreSQL backups
resource "aws_iam_role_policy" "ec2_backup" {
  name = "TechOpsS3BackupPolicy"
  role = aws_iam_role.ec2.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "UploadDatabaseBackups"
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:AbortMultipartUpload"
        ]
        Resource = "${aws_s3_bucket.backups.arn}/postgres/*"
      }
    ]
  })
}

# Restore PostgreSQL backups
resource "aws_iam_role_policy" "ec2_restore" {
  name = "TechOpsS3RestorePolicy"
  role = aws_iam_role.ec2.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = "${aws_s3_bucket.backups.arn}/postgres/*"
      }
    ]
  })
}

resource "aws_iam_role_policy" "github_ecr" {
  name = "Policy"
  role = aws_iam_role.github_ecr.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:CompleteLayerUpload",
          "ecr:GetDownloadUrlForLayer",
          "ecr:InitiateLayerUpload",
          "ecr:PutImage",
          "ecr:UploadLayerPart"
        ]
        Resource = [
          aws_ecr_repository.backend.arn,
          aws_ecr_repository.frontend.arn
        ]
      }
    ]
  })
}

resource "aws_iam_role_policy" "github_deploy" {
  name = "TechOpsSSMDeployPolicy"
  role = aws_iam_role.github_deploy.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "DeployToTechOpsEC2"
        Effect = "Allow"
        Action = "ssm:SendCommand"
        Resource = [
          "arn:aws:ssm:ap-southeast-1::document/AWS-RunShellScript",
          aws_instance.techops.arn
        ]
      },
      {
        Sid      = "CheckDeploymentResult"
        Effect   = "Allow"
        Action   = "ssm:GetCommandInvocation"
        Resource = "*"
      }
    ]
  })
}

resource "aws_iam_instance_profile" "ec2" {
  name = "TechOpsEC2Role"
  path = "/"
  role = aws_iam_role.ec2.name

  lifecycle {
    prevent_destroy = true
  }
}
