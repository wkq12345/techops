resource "aws_instance" "techops" {
  ami           = "ami-09289bc217ad5e9e7"
  instance_type = "t3.small"

  # Networking
  availability_zone           = "ap-southeast-1c"
  subnet_id                   = "subnet-0c688f6007f4f62e2"
  vpc_security_group_ids      = ["sg-0ee234eb7ccd6f7d3"]
  associate_public_ip_address = true
  private_ip                  = "172.31.5.132"
  source_dest_check           = true

  # Access and permissions
  key_name             = "techops"
  iam_instance_profile = aws_iam_instance_profile.ec2.name

  # Instance configuration
  monitoring                           = false
  ebs_optimized                        = true
  hibernation                          = false
  tenancy                              = "default"
  instance_initiated_shutdown_behavior = "stop"

  disable_api_stop        = false
  disable_api_termination = false

  # CPU configuration
  credit_specification {
    cpu_credits = "unlimited"
  }

  capacity_reservation_specification {
    capacity_reservation_preference = "open"
  }

  maintenance_options {
    auto_recovery = "default"
  }

  # Instance metadata security
  metadata_options {
    http_endpoint               = "enabled"
    http_protocol_ipv6          = "disabled"
    http_put_response_hop_limit = 2
    http_tokens                 = "required"
    instance_metadata_tags      = "disabled"
  }

  private_dns_name_options {
    enable_resource_name_dns_a_record    = true
    enable_resource_name_dns_aaaa_record = false
    hostname_type                        = "ip-name"
  }

  # Root storage
  root_block_device {
    volume_size           = 15
    volume_type           = "gp3"
    iops                  = 3000
    throughput            = 125
    encrypted             = false
    delete_on_termination = true
  }

  tags = {
    Name = "techops-devops-lab"
  }

  # Prevent accidental destruction
  lifecycle {
    prevent_destroy = true

    ignore_changes = [
      associate_public_ip_address
    ]
  }
}
